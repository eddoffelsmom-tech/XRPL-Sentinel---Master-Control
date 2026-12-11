import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { assertName, type SecretStore, type Strength } from "./types";

/**
 * Encrypted-file fallback (AES-256-GCM).
 *
 * Key source, in order:
 *   1. SENTINEL_MASTER_KEY (passphrase → scrypt)      strength = "passphrase"
 *   2. <dir>/.keyfile (32 random bytes, mode 0600)    strength = "keyfile"
 *
 * Honest threat model: with a keyfile the ciphertext and key sit on the same
 * disk, so this protects against *leaks* (backups, logs, git, support bundles —
 * backup.mjs never copies `.keyfile`), not against someone who owns the
 * machine. Use SENTINEL_MASTER_KEY, or an OS-native backend, for that.
 *
 * Each entry has its own random 96-bit IV; the secret name is bound as AAD so
 * ciphertexts cannot be swapped between names.
 */

export const FILE_NAME = "secrets.enc.json";
export const KEYFILE_NAME = ".keyfile";
const SCRYPT = { N: 1 << 15, r: 8, p: 1 };

interface Entry {
  iv: string;
  tag: string;
  ct: string;
}
interface FileShape {
  v: 1;
  keySource: "passphrase" | "keyfile";
  salt: string;
  entries: Record<string, Entry>;
}

export interface FileStoreOptions {
  dir: string;
  /** Overrides process.env.SENTINEL_MASTER_KEY (used by tests). */
  passphrase?: string;
}

export class EncryptedFileStore implements SecretStore {
  readonly backend = "encrypted-file" as const;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly opts: FileStoreOptions) {}

  private get passphrase(): string | undefined {
    return this.opts.passphrase ?? (process.env.SENTINEL_MASTER_KEY || undefined);
  }
  get strength(): Strength {
    return this.passphrase ? "passphrase" : "keyfile";
  }
  private get file(): string {
    return path.join(this.opts.dir, FILE_NAME);
  }
  private get keyfile(): string {
    return path.join(this.opts.dir, KEYFILE_NAME);
  }

  private read(): FileShape | null {
    let raw: string;
    try {
      raw = fs.readFileSync(this.file, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
    const j = JSON.parse(raw) as FileShape;
    if (j.v !== 1 || typeof j.entries !== "object") throw new Error("unsupported secrets file format");
    return j;
  }

  private deriveKey(shape: Pick<FileShape, "keySource" | "salt">, create: boolean): Buffer {
    if (shape.keySource === "passphrase") {
      const p = this.passphrase;
      if (!p) throw new Error("secrets file is passphrase-protected but SENTINEL_MASTER_KEY is not set");
      return crypto.scryptSync(p, Buffer.from(shape.salt, "base64"), 32, { ...SCRYPT, maxmem: 128 * 1024 * 1024 });
    }
    try {
      const k = fs.readFileSync(this.keyfile);
      if (k.length !== 32) throw new Error("keyfile has wrong length");
      return k;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      if (!create) throw new Error("keyfile missing — secrets cannot be decrypted (restore it or re-enter secrets)");
      fs.mkdirSync(this.opts.dir, { recursive: true, mode: 0o700 });
      const k = crypto.randomBytes(32);
      fs.writeFileSync(this.keyfile, k, { mode: 0o600, flag: "wx" });
      return k;
    }
  }

  private write(shape: FileShape): void {
    fs.mkdirSync(this.opts.dir, { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(shape, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  private serial<T>(fn: () => T): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => undefined);
    return next;
  }

  async get(name: string): Promise<string | null> {
    assertName(name);
    return this.serial(() => {
      const shape = this.read();
      const e = shape?.entries[name];
      if (!shape || !e) return null;
      const key = this.deriveKey(shape, false);
      try {
        const d = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(e.iv, "base64"));
        d.setAAD(Buffer.from(name));
        d.setAuthTag(Buffer.from(e.tag, "base64"));
        return Buffer.concat([d.update(Buffer.from(e.ct, "base64")), d.final()]).toString("utf8");
      } catch {
        throw new Error(`cannot decrypt '${name}': wrong key or tampered data`);
      }
    });
  }

  async set(name: string, value: string): Promise<void> {
    assertName(name);
    return this.serial(() => {
      let shape = this.read();
      if (!shape) {
        shape = {
          v: 1,
          keySource: this.passphrase ? "passphrase" : "keyfile",
          salt: crypto.randomBytes(16).toString("base64"),
          entries: {},
        };
      }
      const key = this.deriveKey(shape, true);
      const iv = crypto.randomBytes(12);
      const c = crypto.createCipheriv("aes-256-gcm", key, iv);
      c.setAAD(Buffer.from(name));
      const ct = Buffer.concat([c.update(Buffer.from(value, "utf8")), c.final()]);
      shape.entries[name] = {
        iv: iv.toString("base64"),
        tag: c.getAuthTag().toString("base64"),
        ct: ct.toString("base64"),
      };
      this.write(shape);
    });
  }

  async delete(name: string): Promise<void> {
    assertName(name);
    return this.serial(() => {
      const shape = this.read();
      if (!shape || !(name in shape.entries)) return;
      delete shape.entries[name];
      this.write(shape);
    });
  }

  async list(): Promise<string[]> {
    return this.serial(() => Object.keys(this.read()?.entries ?? {}).sort());
  }
}
