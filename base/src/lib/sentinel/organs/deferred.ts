import { Organ } from "../organ";

export type DeferredMode = "disabled" | "read-only";

export class DeferredOrgan extends Organ {
  constructor(
    readonly id: string,
    readonly name: string,
    readonly description: string,
    private readonly mode: DeferredMode,
  ) {
    super();
  }

  protected async onStart(): Promise<void> {
    this.hub.setState(`organ:${this.id}`, {
      status: "deferred",
      mode: this.mode,
      source: "api/state",
      implementationPending: true,
    });
  }
}
