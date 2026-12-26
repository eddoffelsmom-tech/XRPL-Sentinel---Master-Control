import { spawn } from "node:child_process";

export type Backend = "dpapi" | "keychain" | "libsecret" | "encrypted-file";
export type Strength = "os-account" | "passphrase" | "keyfile";

export interface SecretStore {
  readonly backend: Backend;
  readonly strength: Strength;
  get(name: string): Promise<string | null>;
  set(name: string, value: string): Promise<void>;
  delete(name: string): Promise<void>;
  list(): Promise<string[]>;
}

const NAME_RE = /^[A-Za-z0-9_.-]{1,64}$/;

export function assertName(name: string): void {
  if (!NAME_RE.test(name)) throw new Error("invalid secret name");
}

export interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export type Exec = (cmd: string, args: string[], opts?: { stdin?: string; timeoutMs?: number }) => Promise<ExecResult>;

export const defaultExec: Exec = (cmd, args, opts = {}) =>
  new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    } catch (error) {
      resolve({ code: 127, stdout: "", stderr: String(error) });
      return;
    }
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), opts.timeoutMs ?? 15_000);
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ code: 127, stdout, stderr: stderr || String(error) });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(opts.stdin ?? "");
  });
