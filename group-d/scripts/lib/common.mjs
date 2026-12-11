// Shared helpers for backup.mjs / restore.mjs. Plain Node (>=18), zero dependencies.
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const FORMAT = 1;
export const LAST_BACKUP_FILE = ".last-backup.json"; // read by the watchdog (src/lib/sentinel/paths.ts)
export const DUMP_NAME = "db.dump";
export const KEYFILE_NAME = ".keyfile"; // NEVER backed up: it is the key to secrets.enc.json
export const SECRETS_FILE = "secrets.enc.json";

// ── env / args ──────────────────────────────────────────────────────────────
export function loadDotEnv(file = ".env") {
  try {
    for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
      const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
      if (!m || line.trim().startsWith("#")) continue;
      let v = m[2];
      if (/^(["']).*\1$/.test(v)) v = v.slice(1, -1);
      if (process.env[m[1]] === undefined) process.env[m[1]] = v;
    }
  } catch {
    /* no .env — fine */
  }
}

export function parseArgs(argv, { bool = [], multi = [] } = {}) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) {
      out._.push(a);
      continue;
    }
    const key = a.slice(2);
    if (bool.includes(key)) out[key] = true;
    else if (multi.includes(key) || key === "out" || key === "keep" || key === "label") {
      const v = argv[++i];
      if (v === undefined) throw new Error(`--${key} needs a value`);
      if (multi.includes(key)) (out[key] ??= []).push(v);
      else out[key] = v;
    } else throw new Error(`unknown option --${key}`);
  }
  return out;
}

export function dirs() {
  const data = path.resolve(process.env.SENTINEL_DATA_DIR || "data");
  return {
    data,
    logs: path.resolve(process.env.SENTINEL_LOG_DIR || path.join(data, "logs")),
    secrets: path.resolve(process.env.SENTINEL_SECRETS_DIR || path.join(data, "secrets")),
    backups: path.resolve(process.env.SENTINEL_BACKUP_DIR || "backups"),
    plugins: path.resolve(process.env.SENTINEL_PLUGIN_DIR || "plugins"),
  };
}

// ── database connection (password goes via env, never argv) ────────────────
export function dbConn() {
  const raw = process.env.DATABASE_URL;
  if (!raw) throw new Error("DATABASE_URL is not set (env or .env)");
  const u = new URL(raw);
  const name = decodeURIComponent(u.pathname.replace(/^\//, ""));
  if (!name) throw new Error("DATABASE_URL has no database name");
  return {
    name,
    label: `${u.hostname}:${u.port || 5432}/${name}`,
    env: {
      ...process.env,
      PGHOST: u.hostname,
      PGPORT: u.port || "5432",
      PGUSER: decodeURIComponent(u.username),
      PGPASSWORD: decodeURIComponent(u.password),
      PGDATABASE: name,
      PGSSLMODE: u.searchParams.get("sslmode") || process.env.PGSSLMODE || "prefer",
    },
  };
}

// ── process runner ──────────────────────────────────────────────────────────
function bin(name) {
  const d = process.env.PG_BIN_DIR;
  return d ? path.join(d, name) : name;
}

export function run(cmd, args, { env, capture = false } = {}) {
  return new Promise((resolve, reject) => {
    const c = spawn(bin(cmd), args, { env, stdio: capture ? ["ignore", "pipe", "pipe"] : ["ignore", "inherit", "inherit"], windowsHide: true });
    let stdout = "";
    let stderr = "";
    if (capture) {
      c.stdout.on("data", (d) => (stdout += d));
      c.stderr.on("data", (d) => (stderr += d));
    }
    c.on("error", (e) => {
      if (e.code === "ENOENT") {
        reject(new Error(`'${cmd}' not found on PATH. Install the PostgreSQL client tools (or set PG_BIN_DIR to their folder).`));
      } else reject(e);
    });
    c.on("close", (code) => (code === 0 ? resolve({ stdout, stderr }) : reject(new Error(`${cmd} exited with code ${code}${stderr ? `: ${stderr.trim().slice(0, 400)}` : ""}`))));
  });
}

// ── fs helpers ──────────────────────────────────────────────────────────────
export function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash("sha256");
    fs.createReadStream(file).on("data", (d) => h.update(d)).on("error", reject).on("end", () => resolve(h.digest("hex")));
  });
}

export function walkFiles(root) {
  const out = [];
  const stack = [root];
  while (stack.length) {
    const cur = stack.pop();
    let st;
    try {
      st = fs.lstatSync(cur);
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) continue; // never follow links out of the tree
    if (st.isDirectory()) for (const n of fs.readdirSync(cur)) stack.push(path.join(cur, n));
    else if (st.isFile()) out.push(cur);
  }
  return out.sort();
}

export function isInside(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

const posix = (p) => p.split(path.sep).join("/");
export const stamp = (d = new Date()) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z").replace("T", "-");

export function fmtBytes(n) {
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) (n /= 1024), i++;
  return `${n.toFixed(i ? 1 : 0)} ${u[i]}`;
}

function atomicWrite(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

// ── backup ──────────────────────────────────────────────────────────────────
/** Which directories/files are copied alongside the DB dump (relative-to-cwd targets). */
export function defaultIncludes({ logs = true } = {}) {
  const d = dirs();
  const list = [{ src: d.plugins, kind: "dir" }];
  if (logs) list.push({ src: d.logs, kind: "dir" });
  // Encrypted secrets blob only — the keyfile is excluded by name, always.
  list.push({ src: path.join(d.secrets, SECRETS_FILE), kind: "file" });
  return list;
}

export async function createBackup({ out, keep = 14, extra = [], logs = true, label = "", log = console.log } = {}) {
  const conn = dbConn();
  const root = path.resolve(out || dirs().backups);
  fs.mkdirSync(root, { recursive: true });

  // Refuse to start on an obviously full disk (a half-written backup is worse than none).
  try {
    const st = fs.statfsSync(root);
    if (Number(st.bavail) * Number(st.bsize) < 100 * 1024 * 1024) throw new Error("less than 100 MB free in the backup directory");
  } catch (e) {
    if (e && e.message && e.message.startsWith("less than")) throw e;
  }

  const name = `sentinel-${stamp()}${label ? `-${label.replace(/[^A-Za-z0-9_.-]/g, "")}` : ""}`;
  const final = path.join(root, name);
  const partial = path.join(root, `.partial-${name}`);
  fs.mkdirSync(partial, { recursive: true });

  try {
    const files = [];

    log(`• dumping database ${conn.label}`);
    const dump = path.join(partial, DUMP_NAME);
    await run("pg_dump", ["--format=custom", "--no-owner", "--no-privileges", "--file", dump], { env: conn.env });
    await run("pg_restore", ["--list", dump], { env: conn.env, capture: true }); // proves the archive is readable
    const ver = (await run("pg_dump", ["--version"], { env: conn.env, capture: true })).stdout.trim();
    files.push({ path: DUMP_NAME, sha256: await sha256File(dump), bytes: fs.statSync(dump).size });

    const includes = [...defaultIncludes({ logs }), ...extra.map((p) => ({ src: path.resolve(p), kind: fs.existsSync(p) && fs.statSync(p).isDirectory() ? "dir" : "file" }))];
    let n = 0;
    for (const inc of includes) {
      if (!fs.existsSync(inc.src)) continue;
      const list = inc.kind === "dir" ? walkFiles(inc.src) : [inc.src];
      for (const f of list) {
        if (path.basename(f) === KEYFILE_NAME) continue; // hard rule
        const inCwd = isInside(process.cwd(), f);
        const target = inCwd ? posix(path.relative(process.cwd(), f)) : f;
        const arch = `files/${String(n++).padStart(5, "0")}-${path.basename(f)}`;
        fs.mkdirSync(path.join(partial, "files"), { recursive: true });
        fs.copyFileSync(f, path.join(partial, arch));
        files.push({ path: arch, target, absolute: !inCwd, sha256: await sha256File(path.join(partial, arch)), bytes: fs.statSync(path.join(partial, arch)).size });
      }
    }
    log(`• copied ${files.length - 1} file(s)`);

    const totalBytes = files.reduce((a, f) => a + f.bytes, 0);
    const manifest = {
      format: FORMAT,
      app: "xrpl-sentinel",
      createdAt: new Date().toISOString(),
      database: { name: conn.name, host: conn.label, dump: DUMP_NAME, tool: ver },
      files,
      totalBytes,
    };
    fs.writeFileSync(path.join(partial, "manifest.json"), JSON.stringify(manifest, null, 2), { mode: 0o600 });
    fs.renameSync(partial, final);

    // The reminder marker is only written once the backup is complete and verified.
    atomicWrite(
      path.join(root, LAST_BACKUP_FILE),
      JSON.stringify({ at: manifest.createdAt, dir: final, bytes: totalBytes, files: files.length, database: conn.name, format: FORMAT }, null, 2),
    );

    const pruned = prune(root, keep, name);
    log(`✓ backup complete: ${final} (${fmtBytes(totalBytes)})${pruned ? `; pruned ${pruned} old backup(s)` : ""}`);
    return { dir: final, manifest };
  } catch (e) {
    fs.rmSync(partial, { recursive: true, force: true });
    throw e;
  }
}

/** Remove the oldest complete backups beyond `keep`. Only dirs that contain manifest.json are ever touched. */
export function prune(root, keep, protect) {
  if (!(keep > 0)) return 0;
  const all = fs
    .readdirSync(root)
    .filter((n) => n.startsWith("sentinel-") && fs.existsSync(path.join(root, n, "manifest.json")))
    .sort()
    .reverse();
  let removed = 0;
  for (const n of all.slice(keep)) {
    if (n === protect) continue;
    fs.rmSync(path.join(root, n), { recursive: true, force: true });
    removed++;
  }
  return removed;
}

// ── restore helpers ─────────────────────────────────────────────────────────
export function readManifest(dir) {
  const file = path.join(dir, "manifest.json");
  if (!fs.existsSync(file)) throw new Error(`${dir} is not a backup (manifest.json missing)`);
  const m = JSON.parse(fs.readFileSync(file, "utf8"));
  if (m.format !== FORMAT || m.app !== "xrpl-sentinel" || !Array.isArray(m.files)) throw new Error("unsupported or corrupt manifest");
  return m;
}

/** Verify checksums + path safety. Returns a list of problems (empty = good). */
export async function verifyBackup(dir, manifest, { allowAbsolute = false } = {}) {
  const problems = [];
  for (const f of manifest.files) {
    const p = path.resolve(dir, f.path);
    if (!isInside(dir, p)) {
      problems.push(`unsafe archive path: ${f.path}`);
      continue;
    }
    if (f.target !== undefined) {
      if (f.absolute && !allowAbsolute) problems.push(`'${f.target}' is outside the project; pass --allow-absolute to restore it`);
      else if (!f.absolute && !isInside(process.cwd(), path.resolve(f.target))) problems.push(`unsafe restore target: ${f.target}`);
      if (path.basename(f.target) === KEYFILE_NAME) problems.push("backup contains a keyfile — refusing");
    }
    if (!fs.existsSync(p)) {
      problems.push(`missing: ${f.path}`);
      continue;
    }
    if ((await sha256File(p)) !== f.sha256) problems.push(`checksum mismatch: ${f.path}`);
  }
  return problems;
}
