import { secretsDir } from "../paths";
import { logger } from "../logger";
import { EncryptedFileStore } from "./file-store";
import { DpapiStore, KeychainStore, LibsecretStore } from "./native-store";
import { defaultExec, type Exec, type SecretStore } from "./types";

export type { SecretStore, Backend, Strength } from "./types";

const log = logger("secrets");

export interface SelectOptions {
  platform?: NodeJS.Platform;
  exec?: Exec;
  dir?: string;
  /** "auto" (default) | "file" — also settable via SENTINEL_SECRET_BACKEND. */
  prefer?: string;
}

/** Pick the strongest available backend; always falls back to the encrypted file. */
export async function selectSecretStore(o: SelectOptions = {}): Promise<SecretStore> {
  const dir = o.dir ?? secretsDir();
  const exec = o.exec ?? defaultExec;
  const platform = o.platform ?? process.platform;
  const prefer = (o.prefer ?? process.env.SENTINEL_SECRET_BACKEND ?? "auto").toLowerCase();

  if (prefer !== "file") {
    const native =
      platform === "win32"
        ? new DpapiStore(exec, dir)
        : platform === "darwin"
          ? new KeychainStore(exec, dir)
          : new LibsecretStore(exec, dir);
    try {
      if (await native.available()) return native;
      log.info(`native secret backend '${native.backend}' unavailable; using encrypted file`);
    } catch (e) {
      log.warn("native secret backend probe failed; using encrypted file", e);
    }
  }
  const fileStore = new EncryptedFileStore({ dir });
  if (fileStore.strength === "keyfile") {
    log.warn("secrets use a local keyfile (leak-protection only). Set SENTINEL_MASTER_KEY for passphrase protection.");
  }
  return fileStore;
}

const g = globalThis as typeof globalThis & { __sentinelSecretStore?: Promise<SecretStore> };

export function getSecretStore(): Promise<SecretStore> {
  return (g.__sentinelSecretStore ??= selectSecretStore());
}

/** Secret store first, then the process environment. Never throws. */
export async function getSecret(name: string): Promise<string | null> {
  try {
    const v = await (await getSecretStore()).get(name);
    if (v) return v;
  } catch (e) {
    log.warn(`secret store read failed for '${name}'`, e);
  }
  return process.env[name] || null;
}

export async function describeSecretStore(): Promise<{ backend: string; strength: string }> {
  const s = await getSecretStore();
  return { backend: s.backend, strength: s.strength };
}
