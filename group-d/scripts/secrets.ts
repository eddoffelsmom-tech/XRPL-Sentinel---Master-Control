/**
 * Secret management CLI (run with tsx):
 *   npx tsx scripts/secrets.ts set NAME        # value read from stdin / hidden prompt
 *   npx tsx scripts/secrets.ts get NAME        # prints the value (be careful)
 *   npx tsx scripts/secrets.ts delete NAME
 *   npx tsx scripts/secrets.ts list
 *   npx tsx scripts/secrets.ts backend
 *   npx tsx scripts/secrets.ts selftest
 *
 * Secrets are never accepted as command-line arguments (shell history / ps).
 * Writes are deliberately CLI-only: the web UI has no way to set secrets.
 */
import { createInterface } from "node:readline";
import { selectSecretStore } from "../src/lib/sentinel/secrets/index";

async function readValue(): Promise<string> {
  if (!process.stdin.isTTY) {
    const chunks: Buffer[] = [];
    for await (const c of process.stdin) chunks.push(c as Buffer);
    return Buffer.concat(chunks).toString("utf8").replace(/\r?\n$/, "");
  }
  const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
  const w = rl as unknown as { _writeToOutput: (s: string) => void };
  process.stderr.write("Value (hidden): ");
  w._writeToOutput = () => {};
  return new Promise((resolve) =>
    rl.question("", (v) => {
      rl.close();
      process.stderr.write("\n");
      resolve(v);
    }),
  );
}

async function main() {
  const [cmd, name] = process.argv.slice(2);
  const store = await selectSecretStore();
  switch (cmd) {
    case "backend":
      process.stdout.write(`${store.backend} (${store.strength})\n`);
      return;
    case "list":
      process.stdout.write((await store.list()).join("\n") + "\n");
      return;
    case "set": {
      if (!name) throw new Error("usage: set NAME");
      const v = await readValue();
      if (!v) throw new Error("empty value refused");
      await store.set(name, v);
      process.stdout.write(`stored '${name}' in ${store.backend}\n`);
      return;
    }
    case "get": {
      if (!name) throw new Error("usage: get NAME");
      const v = await store.get(name);
      if (v === null) {
        process.stderr.write("not found\n");
        process.exitCode = 1;
      } else process.stdout.write(v + "\n");
      return;
    }
    case "delete":
      if (!name) throw new Error("usage: delete NAME");
      await store.delete(name);
      process.stdout.write(`deleted '${name}'\n`);
      return;
    case "selftest": {
      const n = `selftest_${Date.now()}`;
      const secret = `v-${Math.random().toString(36).slice(2)}-é\n✓`;
      await store.set(n, secret);
      const back = await store.get(n);
      await store.delete(n);
      const gone = (await store.get(n)) === null;
      const ok = back === secret && gone;
      process.stdout.write(`${store.backend}: ${ok ? "OK" : "FAILED"}\n`);
      if (!ok) process.exitCode = 1;
      return;
    }
    default:
      process.stderr.write("commands: set|get|delete|list|backend|selftest\n");
      process.exitCode = 2;
  }
}

main().catch((e) => {
  process.stderr.write(`error: ${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
