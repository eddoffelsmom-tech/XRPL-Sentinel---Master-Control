import fs from "node:fs";
import path from "node:path";
import { assertName, type Backend, type Exec, type SecretStore } from "./types";

/**
 * OS-native adapters. Shared rules:
 *  - the secret is base64-wrapped and passed on STDIN only (never argv);
 *  - every `set` is verified by reading it back;
 *  - a small plain-text name index (names are not secret) powers `list()`.
 *
 * NOTE: only the libsecret adapter and the argv-hygiene of all three are
 * covered by automated tests (fake `Exec`). DPAPI and Keychain were written
 * against the vendor docs but not run on Windows/macOS in this environment —
 * smoke-test with `npx tsx scripts/secrets.ts selftest` on each OS.
 */

const SERVICE = "sentinel";
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
const unb64 = (s: string) => Buffer.from(s.trim(), "base64").toString("utf8");

abstract class NativeBase implements SecretStore {
  abstract readonly backend: Backend;
  readonly strength = "os-account" as const;
  constructor(
    protected readonly exec: Exec,
    protected readonly dir: string,
  ) {}

  protected abstract rawGet(name: string): Promise<string | null>;
  protected abstract rawSet(name: string, b64value: string): Promise<void>;
  protected abstract rawDelete(name: string): Promise<void>;
  abstract available(): Promise<boolean>;

  private get indexFile() {
    return path.join(this.dir, `index.${this.backend}.json`);
  }
  private readIndex(): string[] {
    try {
      return JSON.parse(fs.readFileSync(this.indexFile, "utf8")) as string[];
    } catch {
      return [];
    }
  }
  private writeIndex(names: string[]) {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(this.indexFile, JSON.stringify([...new Set(names)].sort()), { mode: 0o600 });
  }

  async get(name: string) {
    assertName(name);
    const v = await this.rawGet(name);
    return v === null ? null : unb64(v);
  }
  async set(name: string, value: string) {
    assertName(name);
    await this.rawSet(name, b64(value));
    const back = await this.rawGet(name);
    if (back === null || unb64(back) !== value) throw new Error(`${this.backend}: write verification failed for '${name}'`);
    this.writeIndex([...this.readIndex(), name]);
  }
  async delete(name: string) {
    assertName(name);
    await this.rawDelete(name);
    this.writeIndex(this.readIndex().filter((n) => n !== name));
  }
  async list() {
    return this.readIndex();
  }
}

/** Linux: libsecret via `secret-tool` (GNOME Keyring / KWallet). Needs a D-Bus session. */
export class LibsecretStore extends NativeBase {
  readonly backend = "libsecret" as const;
  async available() {
    const r = await this.exec("secret-tool", ["lookup", "service", SERVICE, "account", "__probe__"], { timeoutMs: 5000 });
    // Absent item: exit 1, empty stderr. Missing binary / no D-Bus: 127 or noisy stderr.
    return r.code === 1 && r.stderr.trim() === "" && r.stdout === "";
  }
  protected async rawGet(name: string) {
    const r = await this.exec("secret-tool", ["lookup", "service", SERVICE, "account", name]);
    if (r.code !== 0 || r.stdout === "") return null;
    return r.stdout;
  }
  protected async rawSet(name: string, v: string) {
    const r = await this.exec("secret-tool", ["store", `--label=Sentinel ${name}`, "service", SERVICE, "account", name], {
      stdin: v,
    });
    if (r.code !== 0) throw new Error(`secret-tool store failed (${r.code}): ${r.stderr.trim().slice(0, 120)}`);
  }
  protected async rawDelete(name: string) {
    await this.exec("secret-tool", ["clear", "service", SERVICE, "account", name]);
  }
}

/** macOS: login Keychain via `security`. Commands are fed through `security -i` stdin. */
export class KeychainStore extends NativeBase {
  readonly backend = "keychain" as const;
  async available() {
    const r = await this.exec("security", ["list-keychains"], { timeoutMs: 5000 });
    return r.code === 0;
  }
  protected async rawGet(name: string) {
    const r = await this.exec("security", ["find-generic-password", "-s", SERVICE, "-a", name, "-w"]);
    return r.code === 0 && r.stdout.trim() ? r.stdout.trim() : null;
  }
  protected async rawSet(name: string, v: string) {
    // name is validated [A-Za-z0-9_.-], v is base64 → no quoting hazards.
    const r = await this.exec("security", ["-i"], {
      stdin: `add-generic-password -U -s ${SERVICE} -a ${name} -w ${v}\n`,
    });
    if (r.code !== 0) throw new Error(`security add-generic-password failed (${r.code})`);
  }
  protected async rawDelete(name: string) {
    await this.exec("security", ["delete-generic-password", "-s", SERVICE, "-a", name]);
  }
}

/** Windows: DPAPI (CurrentUser scope) through PowerShell; blobs live in `<dir>/dpapi/<name>.bin`. */
export class DpapiStore extends NativeBase {
  readonly backend = "dpapi" as const;
  private ps = (script: string, stdin?: string) =>
    this.exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], {
      stdin,
      timeoutMs: 20_000,
    });
  private static HEAD = "Add-Type -AssemblyName System.Security; $ErrorActionPreference='Stop'; ";
  private blob(name: string) {
    return path.join(this.dir, "dpapi", `${name}.bin`);
  }
  async available() {
    const r = await this.ps(DpapiStore.HEAD + "[Console]::Out.Write('ok')");
    return r.code === 0 && r.stdout.trim() === "ok";
  }
  protected async rawGet(name: string) {
    let enc: string;
    try {
      enc = fs.readFileSync(this.blob(name), "utf8");
    } catch {
      return null;
    }
    const r = await this.ps(
      DpapiStore.HEAD +
        "$b=[Convert]::FromBase64String(([Console]::In.ReadToEnd()).Trim());" +
        "$p=[Security.Cryptography.ProtectedData]::Unprotect($b,$null,'CurrentUser');" +
        "[Console]::Out.Write([Text.Encoding]::UTF8.GetString($p))",
      enc,
    );
    return r.code === 0 ? r.stdout : null;
  }
  protected async rawSet(name: string, v: string) {
    const r = await this.ps(
      DpapiStore.HEAD +
        "$b=[Text.Encoding]::UTF8.GetBytes(([Console]::In.ReadToEnd()).Trim());" +
        "$p=[Security.Cryptography.ProtectedData]::Protect($b,$null,'CurrentUser');" +
        "[Console]::Out.Write([Convert]::ToBase64String($p))",
      v,
    );
    if (r.code !== 0 || !r.stdout.trim()) throw new Error(`DPAPI protect failed (${r.code})`);
    fs.mkdirSync(path.dirname(this.blob(name)), { recursive: true });
    fs.writeFileSync(this.blob(name), r.stdout.trim(), { mode: 0o600 });
  }
  protected async rawDelete(name: string) {
    fs.rmSync(this.blob(name), { force: true });
  }
}
