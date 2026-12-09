import { MAPPER_METHODS, type MapperMethod, type NavTrigger, type Route } from "pp-sdk";
import { conditionFromKey, conditionKey, conditionsMet } from "./conditions";
import type { PageView, Split } from "./pageviews";
import type { PredictionCell, PredictionTable } from "./predictor";

/**
 * One page view for the Python ML predictor (`ml/`).
 * The conditions that held come from `conditionsMet`, so the model sees the
 * same contexts as the counter and the graph; everything else is what the
 * client knows when a rule on this page fires.
 */
export interface MlRow {
  split: Split;
  route: Route;
  /** The last `k` routes before this one, most recent last. */
  after: Route[];
  /** Condition keys that held before the user left, in emission order. */
  conditions: string[];
  depth: number;
  device: string;
  /** How the user reached this page: the previous page view's trigger, `initial` on the first page. */
  entry: NavTrigger | "initial" | "unknown";
  next: Route | null;
}

export function mlRows(pageviews: readonly PageView[], splits: ReadonlyMap<string, Split>, k = 2): MlRow[] {
  const previous = new Map<string, PageView>();
  for (const pv of pageviews) previous.set(`${pv.sid}#${pv.depth}`, pv);
  const rows: MlRow[] = [];
  for (const pv of pageviews) {
    const split = splits.get(pv.sid);
    if (!split) continue;
    const before = pv.depth > 1 ? previous.get(`${pv.sid}#${pv.depth - 1}`) : undefined;
    rows.push({
      split,
      route: pv.route,
      after: k === 0 ? [] : pv.history.slice(-k),
      conditions: conditionsMet(pv).map(conditionKey),
      depth: pv.depth,
      device: pv.device,
      entry: pv.depth === 1 ? "initial" : (before?.trigger ?? "unknown"),
      next: pv.next_route,
    });
  }
  return rows;
}

/** A prediction table as the ML predictor writes it, with each `when` as a condition key; `undefined` when it is not one. */
export function parsePredictionTable(value: unknown): PredictionTable | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const table = value as Record<string, unknown>;
  if (!MAPPER_METHODS.includes(table.method as never) || !Array.isArray(table.cells) || typeof table.trained_on !== "object") return undefined;
  const cells: PredictionCell[] = [];
  for (const raw of table.cells as unknown[]) {
    const cell = raw as Record<string, unknown>;
    if (typeof cell?.route !== "string" || typeof cell.when !== "string" || typeof cell.n !== "number") return undefined;
    if (!Array.isArray(cell.after) || !cell.after.every((r) => typeof r === "string")) return undefined;
    if (typeof cell.next !== "object" || cell.next === null) return undefined;
    cells.push({
      route: cell.route,
      after: cell.after as Route[],
      when: conditionFromKey(cell.when),
      n: cell.n,
      next: cell.next as Record<string, number>,
    });
  }
  return { method: table.method as MapperMethod, trained_on: table.trained_on as PredictionTable["trained_on"], cells };
}
