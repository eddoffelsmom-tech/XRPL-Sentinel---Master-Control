import { logger } from "../log";
import { secretsDir } from "../paths";
import { EncryptedFileStore } from "./file-store";
import { DpapiStore, KeychainStore, LibsecretStore } from "./native-store";
import { defaultExec, type Exec, type SecretStore } from "./types";

export type { SecretStore, Backend, Strength } from "./types";

const log = logger("secrets");

export interface SelectOptions {
  platform?: NodeJS.Platform;
  exec?: Exec;
  dir?: string;
  prefer?: string;
}

export async function selectSecretStore(options: SelectOptions = {}): Promise<SecretStore> {
  const dir = options.dir ?? secretsDir();
  const exec = options.exec ?? defaultExec;
  const platform = options.platform ?? process.platform;
  const prefer = (options.prefer ?? process.env.SENTINEL_SECRET_BACKEND ?? "auto").toLowerCase();

  if (prefer !== "file") {
    const native =
      platform === "win32"
        ? new DpapiStore(exec, dir)
        : platform === "darwin"
          ? new KeychainStore(exec, dir)
          : new LibsecretStore(exec, dir);
    try {
      if (await native.available()) return native;
      log.info(`native backend '${native.backend}' unavailable; using encrypted file`);
    } catch (error) {
      log.warn(`native backend probe failed; using encrypted file: ${error instanceof Error ? error.message : "unknown error"}`);
    }
  }

  const store = new EncryptedFileStore({ dir });
  if (store.strength === "keyfile") log.warn("secret fallback uses a local keyfile; prefer an OS store or SENTINEL_MASTER_KEY");
  return store;
}

const g = globalThis as typeof globalThis & { __sentinelSecretStore?: Promise<SecretStore> };

export function getSecretStore(): Promise<SecretStore> {
  return (g.__sentinelSecretStore ??= selectSecretStore());
}

/** Store first, then environment; only the secret name is ever written to logs. */
export async function getSecret(name: string): Promise<string | null> {
  const store = await getSecretStore();
  try {
    const stored = await store.get(name);
    if (stored) return stored;
  } catch (error) {
    log.warn(`secret read failed for '${name}': ${error instanceof Error ? error.message : "unknown error"}`);
  }
  return process.env[name] || null;
}

export async function describeSecretStore(): Promise<{ backend: string; strength: string }> {
  const store = await getSecretStore();
  return { backend: store.backend, strength: store.strength };
}
