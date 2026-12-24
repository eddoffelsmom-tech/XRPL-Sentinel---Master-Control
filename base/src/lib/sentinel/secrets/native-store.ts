import fs from "node:fs";
import path from "node:path";
import { assertName, type Backend, type Exec, type SecretStore } from "./types";

const SERVICE = "sentinel";
const encode = (value: string) => Buffer.from(value, "utf8").toString("base64");
const decode = (value: string) => Buffer.from(value.trim(), "base64").toString("utf8");

abstract class NativeBase implements SecretStore {
  abstract readonly backend: Backend;
  readonly strength = "os-account" as const;

  constructor(protected readonly exec: Exec, protected readonly dir: string) {}

  protected abstract rawGet(name: string): Promise<string | null>;
  protected abstract rawSet(name: string, encoded: string): Promise<void>;
  protected abstract rawDelete(name: string): Promise<void>;
  abstract available(): Promise<boolean>;

  private get indexFile(): string {
    return path.join(this.dir, `index.${this.backend}.json`);
  }

  private readIndex(): string[] {
    let raw: string;
    try {
      raw = fs.readFileSync(this.indexFile, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) throw new Error("invalid secret-store index");
    return parsed.filter((name): name is string => typeof name === "string");
  }

  private writeIndex(names: string[]): void {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(this.indexFile, JSON.stringify([...new Set(names)].sort()), { mode: 0o600 });
  }

  async get(name: string): Promise<string | null> {
    assertName(name);
    const value = await this.rawGet(name);
    return value === null ? null : decode(value);
  }

  async set(name: string, value: string): Promise<void> {
    assertName(name);
    await this.rawSet(name, encode(value));
    const stored = await this.rawGet(name);
    if (stored === null || decode(stored) !== value) throw new Error(`${this.backend} secret verification failed`);
    this.writeIndex([...this.readIndex(), name]);
  }

  async delete(name: string): Promise<void> {
    assertName(name);
    await this.rawDelete(name);
    this.writeIndex(this.readIndex().filter((entry) => entry !== name));
  }

  async list(): Promise<string[]> {
    return this.readIndex();
  }
}

export class LibsecretStore extends NativeBase {
  readonly backend = "libsecret" as const;

  async available(): Promise<boolean> {
    const result = await this.exec("secret-tool", ["lookup", "service", SERVICE, "account", "__probe__"], { timeoutMs: 5000 });
    return result.code === 1 && result.stderr.trim() === "" && result.stdout === "";
  }

  protected async rawGet(name: string): Promise<string | null> {
    const result = await this.exec("secret-tool", ["lookup", "service", SERVICE, "account", name]);
    if (result.code === 0) return result.stdout === "" ? null : result.stdout;
    if (result.code === 1 && result.stderr.trim() === "" && result.stdout === "") return null;
    throw new Error(`libsecret lookup failed (${result.code})`);
  }

  protected async rawSet(name: string, value: string): Promise<void> {
    const result = await this.exec("secret-tool", ["store", `--label=Sentinel ${name}`, "service", SERVICE, "account", name], {
      stdin: value,
    });
    if (result.code !== 0) throw new Error(`libsecret write failed (${result.code})`);
  }

  protected async rawDelete(name: string): Promise<void> {
    const result = await this.exec("secret-tool", ["clear", "service", SERVICE, "account", name]);
    if (result.code !== 0 && result.code !== 1) throw new Error(`libsecret delete failed (${result.code})`);
  }
}

export class KeychainStore extends NativeBase {
  readonly backend = "keychain" as const;

  async available(): Promise<boolean> {
    const result = await this.exec("security", ["list-keychains"], { timeoutMs: 5000 });
    return result.code === 0;
  }

  protected async rawGet(name: string): Promise<string | null> {
    const result = await this.exec("security", ["find-generic-password", "-s", SERVICE, "-a", name, "-w"]);
    if (result.code === 0) return result.stdout.trim() || null;
    if (result.code === 44) return null;
    throw new Error(`keychain lookup failed (${result.code})`);
  }

  protected async rawSet(name: string, value: string): Promise<void> {
    const result = await this.exec("security", ["-i"], {
      stdin: `add-generic-password -U -s ${SERVICE} -a ${name} -w ${value}\n`,
    });
    if (result.code !== 0) throw new Error(`keychain write failed (${result.code})`);
  }

  protected async rawDelete(name: string): Promise<void> {
    const result = await this.exec("security", ["delete-generic-password", "-s", SERVICE, "-a", name]);
    if (result.code !== 0 && result.code !== 44) throw new Error(`keychain delete failed (${result.code})`);
  }
}

export class DpapiStore extends NativeBase {
  readonly backend = "dpapi" as const;
  private static readonly HEAD = "Add-Type -AssemblyName System.Security; $ErrorActionPreference='Stop'; ";

  private powershell(script: string, stdin?: string) {
    return this.exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], {
      stdin,
      timeoutMs: 20_000,
    });
  }

  private blob(name: string): string {
    return path.join(this.dir, "dpapi", `${name}.bin`);
  }

  async available(): Promise<boolean> {
    const result = await this.powershell(`${DpapiStore.HEAD}[Console]::Out.Write('ok')`);
    return result.code === 0 && result.stdout.trim() === "ok";
  }

  protected async rawGet(name: string): Promise<string | null> {
    let encrypted: string;
    try {
      encrypted = fs.readFileSync(this.blob(name), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    const result = await this.powershell(
      `${DpapiStore.HEAD}$b=[Convert]::FromBase64String(([Console]::In.ReadToEnd()).Trim());$p=[Security.Cryptography.ProtectedData]::Unprotect($b,$null,'CurrentUser');[Console]::Out.Write([Text.Encoding]::UTF8.GetString($p))`,
      encrypted,
    );
    if (result.code !== 0) throw new Error(`DPAPI unprotect failed (${result.code})`);
    return result.stdout;
  }

  protected async rawSet(name: string, value: string): Promise<void> {
    const result = await this.powershell(
      `${DpapiStore.HEAD}$b=[Text.Encoding]::UTF8.GetBytes(([Console]::In.ReadToEnd()).Trim());$p=[Security.Cryptography.ProtectedData]::Protect($b,$null,'CurrentUser');[Console]::Out.Write([Convert]::ToBase64String($p))`,
      value,
    );
    if (result.code !== 0 || !result.stdout.trim()) throw new Error(`DPAPI protect failed (${result.code})`);
    fs.mkdirSync(path.dirname(this.blob(name)), { recursive: true, mode: 0o700 });
    fs.writeFileSync(this.blob(name), result.stdout.trim(), { mode: 0o600 });
  }

  protected async rawDelete(name: string): Promise<void> {
    fs.rmSync(this.blob(name), { force: true });
  }
}
