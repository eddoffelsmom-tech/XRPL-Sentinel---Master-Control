import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EncryptedFileStore, FILE_NAME, KEYFILE_NAME } from "../src/lib/sentinel/secrets/file-store";
import { selectSecretStore } from "../src/lib/sentinel/secrets";
import { DpapiStore, KeychainStore, LibsecretStore } from "../src/lib/sentinel/secrets/native-store";
import type { Exec } from "../src/lib/sentinel/secrets/types";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "sent-sec-"));
  delete process.env.SENTINEL_MASTER_KEY;
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("EncryptedFileStore (AES-256-GCM)", () => {
  it("round-trips unicode and multi-line secrets; ciphertext holds no plaintext", async () => {
    const s = new EncryptedFileStore({ dir });
    const secret = "sEdTM1uXHVLiHDn1sSz5Hk7ZxRoPiK3\nçé✓";
    await s.set("WALLET_SEED", secret);
    expect(await s.get("WALLET_SEED")).toBe(secret);
    const disk = fs.readFileSync(path.join(dir, FILE_NAME), "utf8");
    expect(disk).not.toContain("sEdTM1");
    expect(s.strength).toBe("keyfile");
  });
  it("creates the keyfile with 0600 on POSIX and a unique IV per write", async () => {
    const s = new EncryptedFileStore({ dir });
    await s.set("A", "same");
    const iv1 = JSON.parse(fs.readFileSync(path.join(dir, FILE_NAME), "utf8")).entries.A.iv;
    await s.set("A", "same");
    const iv2 = JSON.parse(fs.readFileSync(path.join(dir, FILE_NAME), "utf8")).entries.A.iv;
    expect(iv1).not.toBe(iv2);
    if (process.platform !== "win32") expect(fs.statSync(path.join(dir, KEYFILE_NAME)).mode & 0o777).toBe(0o600);
  });
  it("detects tampering and name-swapping (AAD)", async () => {
    const s = new EncryptedFileStore({ dir });
    await s.set("A", "alpha");
    await s.set("B", "bravo");
    const f = path.join(dir, FILE_NAME);
    const j = JSON.parse(fs.readFileSync(f, "utf8"));
    j.entries.A.ct = Buffer.from("xxxxx").toString("base64");
    fs.writeFileSync(f, JSON.stringify(j));
    await expect(s.get("A")).rejects.toThrow(/wrong key or tampered/);
    const j2 = JSON.parse(fs.readFileSync(f, "utf8"));
    j2.entries.A = j2.entries.B; // swap B's ciphertext under A's name
    fs.writeFileSync(f, JSON.stringify(j2));
    await expect(s.get("A")).rejects.toThrow();
  });
  it("passphrase mode: right key works, wrong/missing key fails", async () => {
    const s = new EncryptedFileStore({ dir, passphrase: "correct horse" });
    await s.set("A", "alpha");
    expect(s.strength).toBe("passphrase");
    expect(fs.existsSync(path.join(dir, KEYFILE_NAME))).toBe(false);
    expect(await new EncryptedFileStore({ dir, passphrase: "correct horse" }).get("A")).toBe("alpha");
    await expect(new EncryptedFileStore({ dir, passphrase: "wrong" }).get("A")).rejects.toThrow();
    await expect(new EncryptedFileStore({ dir }).get("A")).rejects.toThrow(/SENTINEL_MASTER_KEY/);
  });
  it("missing keyfile is an explicit error, never a silent new key", async () => {
    const s = new EncryptedFileStore({ dir });
    await s.set("A", "alpha");
    fs.rmSync(path.join(dir, KEYFILE_NAME));
    await expect(s.get("A")).rejects.toThrow(/keyfile missing/);
  });
  it("delete/list/unknown and name validation", async () => {
    const s = new EncryptedFileStore({ dir });
    await s.set("B", "1");
    await s.set("A", "2");
    expect(await s.list()).toEqual(["A", "B"]);
    await s.delete("A");
    expect(await s.get("A")).toBeNull();
    await expect(s.set("../evil", "x")).rejects.toThrow(/invalid secret name/);
  });
  it("concurrent writers do not lose entries", async () => {
    const s = new EncryptedFileStore({ dir });
    await Promise.all(Array.from({ length: 12 }, (_, i) => s.set(`K${i}`, `v${i}`)));
    expect((await s.list()).length).toBe(12);
  });
});

/** In-memory fake of a native keyring CLI that records every argv it sees. */
function fakeNative(kind: "libsecret" | "keychain" | "dpapi") {
  const vault = new Map<string, string>();
  const calls: Array<{ cmd: string; args: string[]; stdin?: string }> = [];
  const exec: Exec = async (cmd, args, o) => {
    calls.push({ cmd, args, stdin: o?.stdin });
    if (kind === "libsecret") {
      const acct = args[args.indexOf("account") + 1];
      if (args[0] === "store") return vault.set(acct, (o?.stdin ?? "")), { code: 0, stdout: "", stderr: "" };
      if (args[0] === "lookup") return vault.has(acct) ? { code: 0, stdout: vault.get(acct)!, stderr: "" } : { code: 1, stdout: "", stderr: "" };
      if (args[0] === "clear") return vault.delete(acct), { code: 0, stdout: "", stderr: "" };
    }
    if (kind === "keychain") {
      if (args[0] === "-i") {
        const m = /-a (\S+) -w (\S+)/.exec(o?.stdin ?? "")!;
        vault.set(m[1], m[2]);
        return { code: 0, stdout: "", stderr: "" };
      }
      if (args[0] === "find-generic-password") {
        const a = args[args.indexOf("-a") + 1];
        return vault.has(a) ? { code: 0, stdout: vault.get(a)! + "\n", stderr: "" } : { code: 44, stdout: "", stderr: "" };
      }
      if (args[0] === "delete-generic-password") return vault.delete(args[args.indexOf("-a") + 1]), { code: 0, stdout: "", stderr: "" };
      if (args[0] === "list-keychains") return { code: 0, stdout: "", stderr: "" };
    }
    return { code: 127, stdout: "", stderr: "no such tool" };
  };
  return { exec, calls, vault };
}

describe("native adapters (fake exec)", () => {
  for (const [kind, Ctor] of [["libsecret", LibsecretStore], ["keychain", KeychainStore]] as const) {
    it(`${kind}: round-trips and never puts the secret on argv`, async () => {
      const f = fakeNative(kind);
      const s = new Ctor(f.exec, dir);
      const secret = "sEdTM1uXHVLiHDn1sSz5Hk7ZxRoPiK3 with 'quotes' and $pecial";
      await s.set("WALLET", secret);
      expect(await s.get("WALLET")).toBe(secret);
      expect(await s.list()).toEqual(["WALLET"]);
      for (const c of f.calls) {
        expect(c.args.join(" ")).not.toContain("sEdTM1");
        expect(c.args.join(" ")).not.toContain(Buffer.from(secret).toString("base64"));
      }
      await s.delete("WALLET");
      expect(await s.get("WALLET")).toBeNull();
    });
    it(`${kind}: fails loudly when the write cannot be verified`, async () => {
      const exec: Exec = async () => ({ code: 0, stdout: "", stderr: "" });
      await expect(new Ctor(exec, dir).set("X", "y")).rejects.toThrow(/verification failed/);
    });
  }
  it("libsecret availability probe distinguishes 'no item' from 'no daemon/binary'", async () => {
    expect(await new LibsecretStore(async () => ({ code: 1, stdout: "", stderr: "" }), dir).available()).toBe(true);
    expect(await new LibsecretStore(async () => ({ code: 1, stdout: "", stderr: "Cannot autolaunch D-Bus" }), dir).available()).toBe(false);
    expect(await new LibsecretStore(async () => ({ code: 127, stdout: "", stderr: "" }), dir).available()).toBe(false);
  });
  it("dpapi: secret is piped on stdin, not argv", async () => {
    const calls: Array<{ args: string[]; stdin?: string }> = [];
    const exec: Exec = async (_c, args, o) => {
      calls.push({ args, stdin: o?.stdin });
      return args.join(" ").includes("Protect(") ? { code: 0, stdout: "QkxPQg==", stderr: "" } : { code: 0, stdout: "ok", stderr: "" };
    };
    const s = new DpapiStore(exec, dir);
    await s.set("A", "topsecret").catch(() => {}); // read-back is faked, only the write call matters
    const w = calls.find((c) => c.args.join(" ").includes("Protect("))!;
    expect(w.stdin).toBe(Buffer.from("topsecret").toString("base64"));
    expect(w.args.join(" ")).not.toContain("topsecret");
  });
});

describe("selectSecretStore", () => {
  it("falls back to the encrypted file when native is unavailable", async () => {
    const s = await selectSecretStore({ dir, platform: "linux", exec: async () => ({ code: 127, stdout: "", stderr: "" }) });
    expect(s.backend).toBe("encrypted-file");
  });
  it("prefer=file skips native probing", async () => {
    let probed = false;
    const s = await selectSecretStore({ dir, prefer: "file", exec: async () => ((probed = true), { code: 0, stdout: "", stderr: "" }) });
    expect(s.backend).toBe("encrypted-file");
    expect(probed).toBe(false);
  });
  it("uses the platform's native backend when it probes OK", async () => {
    const f = fakeNative("keychain");
    expect((await selectSecretStore({ dir, platform: "darwin", exec: f.exec })).backend).toBe("keychain");
  });
});
