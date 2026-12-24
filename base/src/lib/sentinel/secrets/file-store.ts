import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { assertName, type SecretStore, type Strength } from "./types";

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
  passphrase?: string;
}

/** AES-GCM fallback; prefer an OS credential store or SENTINEL_MASTER_KEY. */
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
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    const shape = JSON.parse(raw) as FileShape;
    if (shape.v !== 1 || !shape.entries || typeof shape.entries !== "object") {
      throw new Error("unsupported secrets file format");
    }
    return shape;
  }

  private deriveKey(shape: Pick<FileShape, "keySource" | "salt">, create: boolean): Buffer {
    if (shape.keySource === "passphrase") {
      const passphrase = this.passphrase;
      if (!passphrase) throw new Error("secrets file requires SENTINEL_MASTER_KEY");
      return crypto.scryptSync(passphrase, Buffer.from(shape.salt, "base64"), 32, {
        ...SCRYPT,
        maxmem: 128 * 1024 * 1024,
      });
    }
    try {
      const key = fs.readFileSync(this.keyfile);
      if (key.length !== 32) throw new Error("secret keyfile has invalid length");
      return key;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      if (!create) throw new Error("secret keyfile is missing");
      fs.mkdirSync(this.opts.dir, { recursive: true, mode: 0o700 });
      const key = crypto.randomBytes(32);
      fs.writeFileSync(this.keyfile, key, { mode: 0o600, flag: "wx" });
      return key;
    }
  }

  private write(shape: FileShape): void {
    fs.mkdirSync(this.opts.dir, { recursive: true, mode: 0o700 });
    const temp = `${this.file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(shape, null, 2), { mode: 0o600 });
    fs.renameSync(temp, this.file);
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
      const entry = shape?.entries[name];
      if (!shape || !entry) return null;
      const key = this.deriveKey(shape, false);
      try {
        const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(entry.iv, "base64"));
        decipher.setAAD(Buffer.from(name));
        decipher.setAuthTag(Buffer.from(entry.tag, "base64"));
        return Buffer.concat([decipher.update(Buffer.from(entry.ct, "base64")), decipher.final()]).toString("utf8");
      } catch {
        throw new Error(`cannot decrypt secret '${name}'`);
      }
    });
  }

  async set(name: string, value: string): Promise<void> {
    assertName(name);
    return this.serial(() => {
      const shape: FileShape = this.read() ?? {
        v: 1 as const,
        keySource: this.passphrase ? ("passphrase" as const) : ("keyfile" as const),
        salt: crypto.randomBytes(16).toString("base64"),
        entries: {},
      };
      const key = this.deriveKey(shape, true);
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
      cipher.setAAD(Buffer.from(name));
      const ciphertext = Buffer.concat([cipher.update(Buffer.from(value, "utf8")), cipher.final()]);
      shape.entries[name] = {
        iv: iv.toString("base64"),
        tag: cipher.getAuthTag().toString("base64"),
        ct: ciphertext.toString("base64"),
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
