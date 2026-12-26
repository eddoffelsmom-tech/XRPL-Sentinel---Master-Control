import { Organ } from "../organ";

const RECIPE_CATALOG = [
  {
    id: "market-liquidity-review",
    title: "Market liquidity review",
    source: "scanner",
    description: "Review the displayed spread, depth, and market freshness for configured assets.",
  },
  {
    id: "radar-context-review",
    title: "Radar context review",
    source: "radar",
    description: "Read the current cross-market moves and lead-lag context.",
  },
  {
    id: "portfolio-concentration-review",
    title: "Portfolio concentration review",
    source: "portfolio",
    description: "Review the current watch-only asset allocation and concentration summary.",
  },
] as const;

export class RecipesOrgan extends Organ {
  readonly id = "recipes";
  readonly name = "Recipes (catalog only)";
  readonly description = "Static catalog of informational reviews. Entries cannot be armed or run.";

  protected async onStart(): Promise<void> {
    this.hub.setState("organ:recipes", {
      status: "catalog",
      mode: "read-only",
      entries: RECIPE_CATALOG,
    });
  }
}
