import { Organ } from "../organ";

export interface AutotradeSnapshot {
  status: "deferred";
  mode: "dry-run";
  enabled: false;
  note: string;
}

export const AUTOTRADE_SNAPSHOT: AutotradeSnapshot = {
  status: "deferred",
  mode: "dry-run",
  enabled: false,
  note: "Execution is deferred. This organ publishes status only and cannot be armed or run.",
};

export class AutotradeOrgan extends Organ {
  readonly id = "autotrade";
  readonly name = "Autotrade (deferred)";
  readonly description = "Publishes a dry-run-only status snapshot; no execution behavior is available.";

  protected async onStart(): Promise<void> {
    this.hub.setState("organ:autotrade", { ...AUTOTRADE_SNAPSHOT });
  }
}
