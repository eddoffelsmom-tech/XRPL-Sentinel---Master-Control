import { describe, expect, it, vi } from "vitest";
import { Wallet } from "xrpl";
import { ExecutionGateway, type GatewayDeps } from "@/lib/sentinel/gateway";
import { DryRunSigner, type Signer } from "@/lib/sentinel/signers";
import { intent, LIMITS } from "./helpers";

function liveSigner(over: Partial<Signer> = {}): Signer {
  return {
    kind: "hot_wallet",
    live: true,
    execute: vi.fn(async () => ({ txHash: "TX1", detail: "done" })),
    cancelAll: vi.fn(async () => ({ cancelled: 3, detail: "cancelled 3/3 offers" })),
    ...over,
  };
}

function build(signer: Signer, over: Partial<GatewayDeps> = {}) {
  const audit = vi.fn(async () => 7);
  const engage = vi.fn(async () => undefined);
  const deps: GatewayDeps = {
    signer: () => signer,
    kill: async () => ({ engaged: false }),
    limits: async () => LIMITS,
    usage: async () => ({ xrpToday: 0, tradesToday: 0 }),
    audit,
    engageKill: engage,
    ...over,
  };
  return { gw: new ExecutionGateway(deps), audit, engage };
}

describe("ExecutionGateway", () => {
  it("kill switch blocks before risk and signer; the block is audited", async () => {
    const s = liveSigner();
    const { gw, audit } = build(s, { kill: async () => ({ engaged: true, reason: "panic" }) });
    const r = await gw.submit(intent());
    expect(r.status).toBe("blocked");
    expect(r.decision.reasons.join()).toMatch(/kill_switch/);
    expect(s.execute).not.toHaveBeenCalled();
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ status: "blocked" }));
  });

  it("risk failure blocks and never reaches the signer", async () => {
    const s = liveSigner();
    const { gw } = build(s);
    const r = await gw.submit(intent({ xrp: 5000 }));
    expect(r.status).toBe("blocked");
    expect(s.execute).not.toHaveBeenCalled();
  });

  it("live signer → executed (txHash + audit id); dry-run signer → simulated", async () => {
    const live = await build(liveSigner()).gw.submit(intent());
    expect(live).toMatchObject({ status: "executed", txHash: "TX1", auditId: 7 });
    const dry = await build(new DryRunSigner()).gw.submit(intent());
    expect(dry.status).toBe("simulated");
    expect(dry.detail).toMatch(/dry-run/);
  });

  it("signer errors become 'failed' with secrets redacted from the audit/detail", async () => {
    const w = Wallet.generate();
    const s = liveSigner({ execute: vi.fn(async () => { throw new Error(`boom ${w.seed}`); }) });
    const { gw, audit } = build(s);
    const r = await gw.submit(intent());
    expect(r.status).toBe("failed");
    expect(r.detail).not.toContain(w.seed as string);
    expect(JSON.stringify(audit.mock.calls)).not.toContain(w.seed as string);
  });

  it("fails closed when usage/limits cannot be read", async () => {
    const s = liveSigner();
    const { gw } = build(s, { usage: async () => { throw new Error("db down"); } });
    const r = await gw.submit(intent());
    expect(r.status).toBe("blocked");
    expect(s.execute).not.toHaveBeenCalled();
  });

  it("is idempotent per intent id", async () => {
    const s = liveSigner();
    const { gw } = build(s);
    const i = intent({ id: "same" });
    expect((await gw.submit(i)).status).toBe("executed");
    expect((await gw.submit(i)).status).toBe("blocked");
    expect(s.execute).toHaveBeenCalledTimes(1);
  });

  it("serializes: never two signer calls in flight", async () => {
    let active = 0;
    let max = 0;
    const s = liveSigner({
      execute: vi.fn(async () => {
        active++;
        max = Math.max(max, active);
        await new Promise((r) => setTimeout(r, 15));
        active--;
        return { detail: "ok" };
      }),
    });
    const { gw } = build(s);
    await Promise.all([gw.submit(intent()), gw.submit(intent()), gw.submit(intent())]);
    expect(max).toBe(1);
    expect(s.execute).toHaveBeenCalledTimes(3);
  });

  it("engages the kill switch if the audit write fails after the signer ran", async () => {
    const { gw, engage } = build(liveSigner(), { audit: async () => { throw new Error("disk full"); } });
    const r = await gw.submit(intent());
    expect(r.status).toBe("executed");
    expect(r.auditId).toBeNull();
    expect(r.detail).toMatch(/kill switch engaged/);
    expect(engage).toHaveBeenCalled();
  });

  it("preflight is read-only (no signer, no audit)", async () => {
    const s = liveSigner();
    const { gw, audit } = build(s);
    const d = await gw.preflight(intent());
    expect(d.allow).toBe(true);
    expect(s.execute).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it("panicCancel works while the kill switch is engaged and is audited", async () => {
    const s = liveSigner();
    const { gw, audit } = build(s, { kill: async () => ({ engaged: true, reason: "x" }) });
    const r = await gw.panicCancel("kill");
    expect(r).toMatchObject({ status: "executed", cancelled: 3 });
    expect(s.cancelAll).toHaveBeenCalledTimes(1);
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ status: "executed" }));
  });

  it("panicCancel reports failure instead of throwing", async () => {
    const s = liveSigner({ cancelAll: vi.fn(async () => { throw new Error("rpc down"); }) });
    const r = await build(s).gw.panicCancel("kill");
    expect(r.status).toBe("failed");
    expect(r.detail).toMatch(/rpc down/);
  });
});
